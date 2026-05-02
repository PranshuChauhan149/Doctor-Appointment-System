import validator from "validator";
import bcrypt from "bcrypt";
import User from "../models/User.model.js";
import razorpay from "razorpay";
import jwt from "jsonwebtoken";
import { v2 as cloudinary } from "cloudinary";
import Doctor from "../models/docotor.model.js";
import appointmentModel from "../models/appointmentModel.js";

export const registerUser = async (req, res) => {
  try {
    const { name, email, password } = req.body;
    if (!name || !email || !password) {
      return res.json({ success: false, message: "Missing details" });
    }

    if (!validator.isEmail(email)) {
      return res.json({ success: false, message: "Enter a valid Email" });
    }
    if (password.length < 8) {
      return res.json({ success: false, message: "Enter strong Password" });
    }
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);
    const userData = {
      name,
      email,
      password: hashedPassword,
    };
    const newUser = new User(userData);
    const user = await newUser.save();

    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET);

    res.json({ success: true, token });
  } catch (error) {
    console.log(error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const loginUser = async (req, res) => {
  try {
    const { email, password } = req.body;

    const user = await User.findOne({ email });
    if (!user) {
      return res.json({ success: false, message: "User does not exists" });
    }
    const isMatch = await bcrypt.compare(password, user.password);
    if (isMatch) {
      const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET);

      res.json({ success: true, token });
    } else {
      return res.json({ success: false, message: "Invalid credintails" });
    }
  } catch (error) {
    console.log(error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const getProfile = async (req, res) => {
  try {
    const userId = req.userId;

    const userData = await User.findById(userId).select("-password");
    res.json({ success: true, userData });
  } catch (error) {
    console.log(error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const updateProfile = async (req, res) => {
  try {
    const userId = req.userId;
    const { name, phone, address, dob, gender } = req.body;
    const imageFile = req.file;

    // Validate required fields
    if (!name || !phone || !dob || !gender) {
      return res.json({ success: false, message: "Data Missing" });
    }

    // Update base profile fields
    await User.findByIdAndUpdate(userId, {
      name,
      phone,
      address: address ? JSON.parse(address) : {}, // Parse only if provided
      dob,
      gender,
    });

    // If image uploaded, send to Cloudinary
    if (imageFile) {
      const imageUpload = await cloudinary.uploader.upload(imageFile.path, {
        resource_type: "image",
      });
      const imageUrl = imageUpload.secure_url;

      await User.findByIdAndUpdate(userId, { image: imageUrl });
    }

    res.json({ success: true, message: "Profile Updated" });
  } catch (error) {
    console.log("Update profile error:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const bookAppointment = async (req, res) => {
  const session = await Doctor.startSession();
  session.startTransaction();

  try {
    const userId = req.userId;
    const { docId, slotDate, slotTime } = req.body;

    const existingAppointment = await appointmentModel.findOne({
      docId,
      slotDate,
      slotTime,
      cancelled: false,
    }).session(session);

    if (existingAppointment) {
      await session.abortTransaction();
      session.endSession();
      return res.json({
        success: false,
        message: "This time slot has already been booked. Please select another time.",
      });
    }

    const docData = await Doctor.findById(docId).select("-password").session(session);
    if (!docData) {
      await session.abortTransaction();
      session.endSession();
      return res.json({ success: false, message: "Doctor not found" });
    }

    if (!docData.available) {
      await session.abortTransaction();
      session.endSession();
      return res.json({ success: false, message: "Doctor not available" });
    }

    let slots_booked = docData.slots_booked || {};
    
    if (Array.isArray(slots_booked)) {
      const converted = {};
      for (const dateObj of slots_booked) {
        for (const [date, times] of Object.entries(dateObj)) {
          converted[date] = times;
        }
      }
      slots_booked = converted;
    }

    if (slots_booked[slotDate]) {
      if (slots_booked[slotDate].includes(slotTime)) {
        await session.abortTransaction();
        session.endSession();
        return res.json({
          success: false,
          message: "This time slot has already been booked. Please select another time.",
        });
      } else {
        slots_booked[slotDate].push(slotTime);
      }
    } else {
      slots_booked[slotDate] = [slotTime];
    }

    docData.slots_booked = slots_booked;
    await docData.save({ session });

    const userData = await User.findById(userId).select("-password").session(session);

    const appointmentData = {
      userId,
      docId,
      userData,
      docData,
      amount: docData.fees,
      slotTime,
      slotDate,
      date: Date.now(),
    };

    const newAppointment = new appointmentModel(appointmentData);
    await newAppointment.save({ session });

    await session.commitTransaction();
    session.endSession();

    res.json({ success: true, message: "Appointment Booked" });
  } catch (error) {
    await session.abortTransaction();
    session.endSession();

    console.log("Book Appointment Error:", error);

    if (error.code === 11000) {
      return res.json({
        success: false,
        message: "This time slot has already been booked. Please select another time.",
      });
    }

    return res.status(500).json({ success: false, message: error.message });
  }
};

export const listAppointment = async (req, res) => {
  try {
    const userId = req.userId;
    const appointments = await appointmentModel.find({ userId });

    res.json({ success: true, appointments });
  } catch (error) {
    console.log("Book Appointment Error:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const cancelAppointment = async (req, res) => {
  const session = await Doctor.startSession();
  session.startTransaction();

  try {
    const userId = req.userId;
    const { appointmentId } = req.body;

    const appointmentData = await appointmentModel
      .findById(appointmentId)
      .session(session);

    if (!appointmentData) {
      await session.abortTransaction();
      session.endSession();
      return res.json({ success: false, message: "Appointment not found" });
    }

    if (appointmentData.userId.toString() !== userId) {
      await session.abortTransaction();
      session.endSession();
      return res.json({ success: false, message: "Unauthorized action" });
    }

    if (appointmentData.cancelled) {
      await session.abortTransaction();
      session.endSession();
      return res.json({
        success: false,
        message: "Appointment is already cancelled",
      });
    }

    appointmentData.cancelled = true;
    await appointmentData.save({ session });

    const { docId, slotDate, slotTime } = appointmentData;

    const doctorData = await Doctor.findById(docId).session(session);
    if (doctorData) {
      let slots_booked = doctorData.slots_booked || {};
      
      if (Array.isArray(slots_booked)) {
        const converted = {};
        for (const dateObj of slots_booked) {
          for (const [date, times] of Object.entries(dateObj)) {
            converted[date] = times;
          }
        }
        slots_booked = converted;
      }

      if (slots_booked[slotDate] && slots_booked[slotDate].includes(slotTime)) {
        slots_booked[slotDate] = slots_booked[slotDate].filter(
          (time) => time !== slotTime
        );

        if (slots_booked[slotDate].length === 0) {
          delete slots_booked[slotDate];
        }

        doctorData.slots_booked = slots_booked;
        await doctorData.save({ session });
      }
    }

    await session.commitTransaction();
    session.endSession();

    return res.json({
      success: true,
      message: "Appointment cancelled successfully",
    });
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    console.log("Cancel Appointment Error:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};
