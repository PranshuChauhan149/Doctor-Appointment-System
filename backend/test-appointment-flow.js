import 'dotenv/config';
import mongoose from 'mongoose';
import Doctor from './models/docotor.model.js';
import User from './models/User.model.js';
import appointmentModel from './models/appointmentModel.js';
import bcrypt from 'bcrypt';

const TEST_SLOT_DATE = '2_5_2026';
const TEST_SLOT_TIME = '10:00';

async function connectDB() {
  try {
    await mongoose.connect(process.env.MONGOOSE_URL);
    console.log('✅ Connected to MongoDB');
  } catch (error) {
    console.error('❌ DB Connection Error:', error);
    process.exit(1);
  }
}

async function cleanupTestData(testUserId, testDocId) {
  console.log('\n🧹 Cleaning up test data...');
  try {
    if (testUserId) {
      await User.findByIdAndDelete(testUserId);
      await appointmentModel.deleteMany({ userId: testUserId });
    }
    if (testDocId) {
      const doctor = await Doctor.findById(testDocId);
      if (doctor) {
        doctor.slots_booked = {};
        await doctor.save();
      }
    }
    console.log('✅ Test data cleaned up');
  } catch (error) {
    console.log('⚠️ Cleanup warning:', error.message);
  }
}

async function createTestUser() {
  const salt = await bcrypt.genSalt(10);
  const hashedPassword = await bcrypt.hash('testpassword123', salt);
  
  const user = new User({
    name: 'Test User',
    email: `test_user_${Date.now()}@test.com`,
    password: hashedPassword,
  });
  
  await user.save();
  console.log('✅ Test user created:', user._id);
  return user;
}

async function createTestDoctor() {
  const salt = await bcrypt.genSalt(10);
  const hashedPassword = await bcrypt.hash('doctorpassword123', salt);
  
  const doctor = new Doctor({
    name: 'Dr. Test Doctor',
    email: `test_doctor_${Date.now()}@test.com`,
    password: hashedPassword,
    speciality: 'General Medicine',
    degree: 'MBBS',
    experience: '5 years',
    about: 'Test doctor for validation',
    available: true,
    address: { line1: '123 Test St', line2: 'Test City' },
    date: Date.now(),
    slots_booked: {},
    fees: 500,
  });
  
  await doctor.save();
  console.log('✅ Test doctor created:', doctor._id);
  return doctor;
}

async function bookAppointmentDirect(userId, docId, slotDate, slotTime) {
  const session = await Doctor.startSession();
  session.startTransaction();

  try {
    const existingAppointment = await appointmentModel.findOne({
      docId,
      slotDate,
      slotTime,
      cancelled: false,
    }).session(session);

    if (existingAppointment) {
      await session.abortTransaction();
      session.endSession();
      return { 
        success: false, 
        message: 'Slot already booked (appointment check)',
        reason: 'duplicate_appointment' 
      };
    }

    const docData = await Doctor.findById(docId).select('-password').session(session);
    if (!docData || !docData.available) {
      await session.abortTransaction();
      session.endSession();
      return { success: false, message: 'Doctor not available' };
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
        return { 
          success: false, 
          message: 'Slot already booked (slots_booked check)',
          reason: 'duplicate_slot' 
        };
      } else {
        slots_booked[slotDate].push(slotTime);
      }
    } else {
      slots_booked[slotDate] = [slotTime];
    }

    docData.slots_booked = slots_booked;
    await docData.save({ session });

    const userData = await User.findById(userId).select('-password').session(session);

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

    return { 
      success: true, 
      message: 'Appointment booked',
      appointmentId: newAppointment._id 
    };
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    
    if (error.code === 11000) {
      return { 
        success: false, 
        message: 'Duplicate key error',
        reason: 'duplicate_key' 
      };
    }
    throw error;
  }
}

async function cancelAppointmentDirect(userId, appointmentId) {
  const session = await Doctor.startSession();
  session.startTransaction();

  try {
    const appointmentData = await appointmentModel
      .findById(appointmentId)
      .session(session);

    if (!appointmentData) {
      await session.abortTransaction();
      session.endSession();
      return { success: false, message: 'Appointment not found' };
    }

    if (appointmentData.userId.toString() !== userId.toString()) {
      await session.abortTransaction();
      session.endSession();
      return { success: false, message: 'Unauthorized action' };
    }

    if (appointmentData.cancelled) {
      await session.abortTransaction();
      session.endSession();
      return { success: false, message: 'Already cancelled' };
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

    return { success: true, message: 'Appointment cancelled' };
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    throw error;
  }
}

async function verifyState(docId, slotDate, slotTime, expectedSlotBooked, expectedActiveAppointment) {
  console.log('\n🔍 Verifying state consistency...');
  
  const doctor = await Doctor.findById(docId);
  let slots_booked = doctor.slots_booked || {};
  
  if (Array.isArray(slots_booked)) {
    const converted = {};
    for (const dateObj of slots_booked) {
      for (const [date, times] of Object.entries(dateObj)) {
        converted[date] = times;
      }
    }
    slots_booked = converted;
  }
  
  const isSlotInBooked = slots_booked[slotDate] && slots_booked[slotDate].includes(slotTime);
  
  console.log(`   slots_booked contains [${slotDate}:${slotTime}]: ${isSlotInBooked}`);
  console.log(`   Expected: ${expectedSlotBooked}`);
  
  const activeAppointment = await appointmentModel.findOne({
    docId,
    slotDate,
    slotTime,
    cancelled: false,
  });
  
  console.log(`   Active appointment exists: ${!!activeAppointment}`);
  console.log(`   Expected: ${expectedActiveAppointment}`);
  
  const slotConsistent = isSlotInBooked === expectedSlotBooked;
  const appointmentConsistent = !!activeAppointment === expectedActiveAppointment;
  const bothConsistent = isSlotInBooked === !!activeAppointment;
  
  if (slotConsistent && appointmentConsistent && bothConsistent) {
    console.log('✅ State is CONSISTENT');
    return true;
  } else {
    console.log('❌ State is INCONSISTENT!');
    if (!bothConsistent) {
      console.log(`   ⚠️ slots_booked (${isSlotInBooked}) != active appointment (${!!activeAppointment})`);
    }
    return false;
  }
}

async function runTestFlow() {
  let testUser = null;
  let testDoctor = null;
  let appointmentId = null;
  let allPassed = true;

  try {
    await connectDB();

    console.log('\n' + '='.repeat(60));
    console.log('📋 Appointment Flow Validation Test');
    console.log('='.repeat(60));

    console.log('\n--- Phase 1: Setup ---');
    testUser = await createTestUser();
    testDoctor = await createTestDoctor();

    console.log('\n--- Phase 2: Initial State Verification ---');
    await verifyState(
      testDoctor._id, 
      TEST_SLOT_DATE, 
      TEST_SLOT_TIME, 
      false,  // expectedSlotBooked
      false   // expectedActiveAppointment
    );

    console.log('\n--- Phase 3: First Booking (Should SUCCEED) ---');
    const result1 = await bookAppointmentDirect(
      testUser._id, 
      testDoctor._id, 
      TEST_SLOT_DATE, 
      TEST_SLOT_TIME
    );
    console.log(`Result: ${result1.success ? '✅ SUCCESS' : '❌ FAILED'} - ${result1.message}`);
    
    if (result1.success) {
      appointmentId = result1.appointmentId;
      console.log(`Appointment ID: ${appointmentId}`);
    } else {
      allPassed = false;
    }

    console.log('\n--- Phase 4: Verify After First Booking ---');
    const verify1 = await verifyState(
      testDoctor._id, 
      TEST_SLOT_DATE, 
      TEST_SLOT_TIME, 
      true,   // expectedSlotBooked
      true    // expectedActiveAppointment
    );
    if (!verify1) allPassed = false;

    console.log('\n--- Phase 5: Duplicate Booking Attempt (Should FAIL) ---');
    const result2 = await bookAppointmentDirect(
      testUser._id, 
      testDoctor._id, 
      TEST_SLOT_DATE, 
      TEST_SLOT_TIME
    );
    console.log(`Result: ${!result2.success ? '✅ CORRECTLY FAILED' : '❌ SHOULD HAVE FAILED'} - ${result2.message}`);
    if (result2.success) allPassed = false;

    console.log('\n--- Phase 6: Verify State Still Consistent After Failed Booking ---');
    const verify2 = await verifyState(
      testDoctor._id, 
      TEST_SLOT_DATE, 
      TEST_SLOT_TIME, 
      true,   // expectedSlotBooked
      true    // expectedActiveAppointment
    );
    if (!verify2) allPassed = false;

    console.log('\n--- Phase 7: Cancel Appointment (Should SUCCEED) ---');
    if (appointmentId) {
      const result3 = await cancelAppointmentDirect(testUser._id, appointmentId);
      console.log(`Result: ${result3.success ? '✅ SUCCESS' : '❌ FAILED'} - ${result3.message}`);
      if (!result3.success) allPassed = false;
    } else {
      console.log('⚠️ Skipping - no appointment to cancel');
      allPassed = false;
    }

    console.log('\n--- Phase 8: Verify State After Cancellation ---');
    const verify3 = await verifyState(
      testDoctor._id, 
      TEST_SLOT_DATE, 
      TEST_SLOT_TIME, 
      false,  // expectedSlotBooked
      false   // expectedActiveAppointment
    );
    if (!verify3) allPassed = false;

    console.log('\n--- Phase 9: Re-Book Same Slot (Should SUCCEED) ---');
    const result4 = await bookAppointmentDirect(
      testUser._id, 
      testDoctor._id, 
      TEST_SLOT_DATE, 
      TEST_SLOT_TIME
    );
    console.log(`Result: ${result4.success ? '✅ SUCCESS' : '❌ FAILED'} - ${result4.message}`);
    if (result4.success) {
      appointmentId = result4.appointmentId;
    } else {
      allPassed = false;
    }

    console.log('\n--- Phase 10: Verify Final State After Re-Booking ---');
    const verify4 = await verifyState(
      testDoctor._id, 
      TEST_SLOT_DATE, 
      TEST_SLOT_TIME, 
      true,   // expectedSlotBooked
      true    // expectedActiveAppointment
    );
    if (!verify4) allPassed = false;

    console.log('\n' + '='.repeat(60));
    console.log('📊 Test Summary');
    console.log('='.repeat(60));
    if (allPassed) {
      console.log('🎉 ALL TESTS PASSED!');
      console.log('✅ Booking prevents duplicates');
      console.log('✅ Cancellation releases slots correctly');
      console.log('✅ Re-booking works after cancellation');
      console.log('✅ slots_booked and appointment records stay in sync');
    } else {
      console.log('❌ SOME TESTS FAILED');
      process.exit(1);
    }

  } catch (error) {
    console.error('\n❌ Test Error:', error);
    allPassed = false;
    process.exit(1);
  } finally {
    if (testUser || testDoctor) {
      await cleanupTestData(testUser?._id, testDoctor?._id);
    }
    await mongoose.disconnect();
    console.log('\n✅ Disconnected from MongoDB');
    
    if (!allPassed) {
      process.exit(1);
    }
  }
}

runTestFlow();
